package demo;

import demo.model.Person;

public class App {
    public static void main(String[] args) {
        Person person = new Person();
        person.setName("Orca");
        person.setAge(3);
        System.out.println(new Greeter().greet(person));
    }
}
