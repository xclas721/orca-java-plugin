package demo;

import demo.model.Person;

public class Greeter implements Greeting {
    @Override
    public String greet(Person person) {
        return "Hello, " + person.getName() + " (" + person.getAge() + ")";
    }
}
